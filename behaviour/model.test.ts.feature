Feature: Monitor model

  @UC-MONITOR-6
  Scenario: I filter traffic by caller and words
    When I filter traffic by caller and words
    Then only matching calls remain
