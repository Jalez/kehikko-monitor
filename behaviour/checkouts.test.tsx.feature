Feature: Monitor checkouts

  @UC-MONITOR-20
  Scenario: I inspect checkout usage
    When I inspect checkout usage
    Then the largest spaces come first
