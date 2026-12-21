Feature: Monitor quality

  @UC-MONITOR-12
  Scenario: I inspect the connection
    When I inspect the connection
    Then I see the verdict and latency and loss

  @UC-MONITOR-13
  Scenario: I run a speed test
    When I run a speed test
    Then the test measures download and upload

  @UC-MONITOR-14
  Scenario: I cancel a speed test
    When I cancel a speed test
    Then the last result survives

  @UC-MONITOR-15
  Scenario: a connection problem persists
    When a connection problem persists
    Then the Inbox warns after a minute
